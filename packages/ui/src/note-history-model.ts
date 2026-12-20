import type { LocalVersion, NoteVersion } from "./host";
import { mergeTimeline } from "./timeline.ts";

export function historyRows(local: LocalVersion[], sync: NoteVersion[]) {
  const rows = mergeTimeline(local, sync).sort((a, b) => {
    const time = (value: string) => Date.parse(value) || 0;
    return time(b.time) - time(a.time);
  });
  return rows.map((row, index) => ({
    ...row,
    change: rows[index + 1] ? row.size - rows[index + 1].size : null,
  }));
}
