// When a table, canvas or drawing of an object notebook was made and last
// changed. A note keeps both in itself and the core writes them with an edit;
// these files keep them where their other properties are. The dates of the
// disk are no help: a file that came by sync is new on every other device.
// Written once per sitting, like a note's.
import { rowsOf, someRows } from "./base-rows.ts";
import { readProperties, writeProperty } from "./base-write.ts";
import { isBlank } from "./base-model.ts";
import { companionPath } from "./companion.ts";
import { withDrawingSaved } from "./drawing-model.ts";
import type { Json, NoteHost, ObjectProperty, Snapshot } from "./host";

/** As long as the core waits before it writes a note's `updated` again. */
const QUIET = 30 * 60_000;
/** The file's own save, and what follows from it, is over by then. */
const AFTER = 1_500;
const DATED = /\.(canvas|csv|excalidraw(\.md)?)$/i;

export const FILE_DATES: readonly ObjectProperty[] = (["created", "updated"] as const).map((key) => ({ key, kind: "date", auto: true }));

const two = (value: number) => String(value).padStart(2, "0");
/** As the core writes it in a note: local time and how far it is from UTC. */
export function noteTime(now: Date): string {
  const off = -now.getTimezoneOffset();
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}T${two(now.getHours())}:${two(now.getMinutes())}:${two(now.getSeconds())}`
    + `${off < 0 ? "-" : "+"}${two(Math.floor(Math.abs(off) / 60))}:${two(Math.abs(off) % 60)}`;
}

/** What the disk knows, for a file made before its dates were kept. */
export async function diskDates(host: NoteHost, path: string): Promise<{ created?: string; updated?: string }> {
  const source = `filters: ${JSON.stringify(`file.path == ${JSON.stringify(path)}`)}\nviews:\n  - type: table\n    name: All\n    order:\n      - file.ctime\n      - file.mtime\n`;
  const [created, updated] = rowsOf(await someRows(host, null, 1, {}, { source }))[0]?.cells ?? [];
  const time = (value: Json | undefined) => {
    const at = typeof value === "string" || typeof value === "number" ? new Date(value) : null;
    return at && !Number.isNaN(at.getTime()) ? noteTime(at) : undefined;
  };
  return { created: time(created), updated: time(updated) };
}

async function stamp(host: NoteHost, path: string, made: boolean, now: string): Promise<void> {
  if (await host.notebookKind?.() !== "objects") return;
  const values = Object.fromEntries((await host.properties(await readProperties(host, path))).properties ?? []) as Record<string, Json>;
  const created = !isBlank(values.created) ? null : made ? now : (await diskDates(host, path).catch(() => null))?.created ?? null;
  const write = () => writeProperty(host, path, { set: { ...(created ? { created } : {}), updated: now } });
  // The dates of a drawing that is a note are in its own text, which an open drawing holds too.
  if (companionPath(path)) await write();
  else await withDrawingSaved(path, async (): Promise<Snapshot> => { await write(); return host.readNote(path); });
}

const sittings = new WeakMap<object, Map<string, number>>();

/** Call it after a file was written. `made`: it was created just now. Nothing waits for it, and a date that cannot be written is no problem of the edit. */
export function fileEdited(host: NoteHost, path: string, made = false, clock = Date.now, later: (run: () => void, ms: number) => void = (run, ms) => { setTimeout(run, ms); }): void {
  if (host.cardOnly || !DATED.test(path) || /^Templates\//.test(path)) return;
  const saves = sittings.get(host) ?? new Map<string, number>();
  sittings.set(host, saves);
  const last = saves.get(path);
  const now = clock();
  saves.set(path, now);
  if (last !== undefined && now - last < QUIET) return;
  later(() => void stamp(host, path, made, noteTime(new Date(now))).catch(() => { saves.delete(path); }), AFTER);
}
