import type { LocalVersion, NoteVersion } from "./host";
import { mergeTimeline, moment, type DeviceVersions } from "./timeline.ts";

export function historyRows(local: LocalVersion[], sync: NoteVersion[], devices: readonly DeviceVersions[] = []) {
  const merged = mergeTimeline(local, sync, devices);
  const times = new Map(merged.map((row) => [row.revision, moment(row.time) || 0]));
  // A version without a time comes right after the older one next to it in the
  // sync list, which is in order; the first there is the text now.
  let older = 0;
  for (const { revision } of [...sync].reverse()) {
    // To the minute only, a time can lie before that of the version it followed.
    if (times.get(revision) && revision === sync[0].revision && !Date.parse(sync[0].time)) times.set(revision, Infinity);
    else if (times.get(revision)) times.set(revision, older = Math.max(older, times.get(revision)!));
    else times.set(revision, revision === sync[0].revision ? Infinity : older);
  }
  // Equal times keep the sync list's order.
  const place = new Map(sync.map(({ revision }, index) => [revision, index]));
  const rows = merged.sort((a, b) => {
    const [one, other] = [times.get(a.revision)!, times.get(b.revision)!];
    return one === other ? (place.get(a.revision) ?? 0) - (place.get(b.revision) ?? 0) : other > one ? 1 : -1;
  });
  return rows.map((row, index) => ({
    ...row,
    change: rows[index + 1] ? row.size - rows[index + 1].size : null,
  }));
}
