// Merged per-note timeline. Local snapshots and sync versions share the
// revision shape; the merge and its stable ordering live here so the panel
// behaves the same on desktop, web and Android.

import type { LocalVersion, NoteVersion } from "./host";

export type TimelineRow = {
  revision: string;
  time: string;
  device: string;
  size: number;
  /** `device`: kept only on another device of the group, and read from there when chosen. */
  source: "local" | "sync" | "device";
  /** For `device`: which one, for the host. */
  at?: string;
  kind?: string;
  deleted?: boolean;
};

/** What another device of the group keeps. */
export type DeviceVersions = { id: string; name: string; versions: LocalVersion[] };

export function mergeTimeline(local: LocalVersion[], sync: NoteVersion[], devices: readonly DeviceVersions[] = []): TimelineRow[] {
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
    ...devices.flatMap(({ id, name, versions }) => versions.map((row) => ({
      revision: row.revision,
      time: row.time,
      device: name,
      size: row.size,
      source: "device" as const,
      at: id,
      kind: row.kind,
      deleted: row.deleted,
    }))),
  ];
  // A local copy of a synced version is one row: local first keeps the
  // richer kind and the deterministic order the core merge uses, and needs no
  // other device to be on.
  const seen = new Map<string, TimelineRow>();
  return rows.filter((row) => {
    const same = seen.get(row.revision);
    // The mesh does not know when a version was written; the device that keeps it does.
    if (same) { same.time ||= row.time; return false; }
    seen.set(row.revision, row);
    return true;
  });
}

/**
 * When a version was written, or NaN. A server's versions come with the time as
 * file names have it, "2026-12-31 14.03", in UTC and to the minute.
 */
export function moment(time: string): number {
  const named = /^(\d{4}-\d{2}-\d{2}) (\d{2})\.(\d{2})$/.exec(time);
  return Date.parse(named ? `${named[1]}T${named[2]}:${named[3]}:00Z` : time);
}
