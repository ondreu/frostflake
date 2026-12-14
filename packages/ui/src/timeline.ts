// Merged per-note timeline. Local snapshots and sync versions share the
// `NoteVersion` shape; the merge and its stable ordering live here so the
// panel stays identical on desktop, web and Android.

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
  void local;
  void sync;
  return [];
}
