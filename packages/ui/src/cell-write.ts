// Writing one cell of a CSV file, or of a CSV block in a note, when the file
// may change elsewhere at any moment. A cell is found again by what is around
// it, never by its place alone; when that is not certain, nothing is written.
// No React here, so `node --test` runs it.
import { csvFences } from "./csv-fence.ts";
import type { NoteHost, Snapshot } from "./host.ts";

export type Position = { row: number; column: number };
/** One version of the text, and which of its CSV blocks is meant (none: the whole file). */
export type CellPlace = { note: Snapshot; blockIndex?: number };
type CellHost = Pick<NoteHost, "readNote" | "editNote" | "planCellEdit" | "planCsvBlockEdit" | "csvBlock" | "sheet">;
type Rows = string[][];

/** The cell no longer holds what the user saw, or cannot be told apart. Nothing was written. */
export class CellConflict extends Error {
  /** The latest version, when the table was found in it. */
  place: CellPlace | null;

  constructor(place: CellPlace | null) {
    super("The cell changed elsewhere.");
    this.place = place;
  }
}

const cellOf = (rows: Rows, at: Position) => rows[at.row]?.[at.column] ?? "";
const same = (a: string[] | undefined, b: string[] | undefined) => JSON.stringify(a) === JSON.stringify(b);

export async function readRows(host: CellHost, place: CellPlace): Promise<Rows> {
  const grid = place.blockIndex === undefined ? await host.sheet(place.note.source)
    : (await host.csvBlock(place.note.source, place.blockIndex)).grid;
  if ("error" in grid) throw { kind: "failed", code: "invalid_sheet", message: grid.error };
  return grid.rows;
}

/** Which CSV block of `next` is block `index` of `source`; undefined when it is not certain. */
export function sameBlock(source: string, index: number, next: string): number | undefined {
  const before = csvFences(source).map((fence) => fence.text);
  const after = csvFences(next).map((fence) => fence.text);
  // Of two alike, one may have gone and another come: which is which cannot be told.
  const alike = (all: string[]) => all.filter((text) => text === before[index]).length;
  if (alike(before) > 1 || alike(after) > 1) return undefined;
  // At most one block changed, and all the others stand where they stood.
  if (before.length === after.length && before.filter((text, i) => text !== after[i]).length <= 1) return index;
  const found = after.indexOf(before[index]);
  return found < 0 ? undefined : found;
}

/** Whether `at` is surely the same cell of the same row in both versions; its own row may have changed only if nothing else did. */
export function sameCell(before: Rows, after: Rows, at: Position): boolean {
  if (cellOf(before, at) !== cellOf(after, at)) return false;
  if (JSON.stringify(before) === JSON.stringify(after)) return true;
  // Of two rows alike, one may have gone and another come.
  const alike = (rows: Rows) => rows.filter((row) => same(row, before[at.row])).length;
  if (alike(before) > 1 || alike(after) > 1) return false;
  if (at.row > 0 && !same(before[0], after[0])) return false;
  if (before.length === after.length
    && (same(before[at.row], after[at.row]) || before.every((row, i) => i === at.row || same(row, after[i])))) return true;
  return at.row < before.length && same(before[at.row], after[at.row]);
}

/** `place` in the newest version of its file, or null when its block cannot be told. */
async function follow(host: CellHost, place: CellPlace): Promise<CellPlace | null> {
  const note = await host.readNote(place.note.path);
  if (note.source === place.note.source || place.blockIndex === undefined) return { ...place, note };
  const blockIndex = sameBlock(place.note.source, place.blockIndex, note.source);
  return blockIndex === undefined ? null : { note, blockIndex };
}

/**
 * Writes `value` into a cell that holds `before`; throws `CellConflict`, writing nothing, when it does not.
 * `previous` is the text just before this write, with whatever else changed meanwhile.
 */
export async function writeCell(host: CellHost, start: CellPlace, at: Position, before: string, value: string): Promise<CellPlace & { previous: string }> {
  let place = start;
  let rows = await readRows(host, place);
  if (cellOf(rows, at) !== before) throw new CellConflict(place);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { note, blockIndex } = place;
    const patch = blockIndex === undefined
      ? await host.planCellEdit(note.source, at.row, at.column, value)
      : await host.planCsvBlockEdit(note.source, blockIndex, { op: "set_cell", row: at.row, column: at.column, value });
    if (!patch) return { ...place, previous: note.source };
    try {
      return { note: await host.editNote({ path: note.path, revision: note.revision, patches: [patch] }), blockIndex, previous: note.source };
    } catch (error) {
      if ((error as { kind?: string } | null)?.kind !== "conflict") throw error;
    }
    const next = await follow(host, place);
    if (!next) throw new CellConflict(null);
    const now = await readRows(host, next).catch(() => null);
    if (!now || !sameCell(rows, now, at)) throw new CellConflict(now && next);
    place = next;
    rows = now;
  }
  throw new CellConflict(place);
}

/** `rows` with one cell changed, grown as far as the cell needs. */
export function put(rows: Rows, at: Position, value: string): Rows {
  if (at.row >= rows.length && !value) return rows;
  const next = [...rows];
  while (next.length <= at.row) next.push([]);
  const row = [...next[at.row]];
  while (row.length <= at.column) row.push("");
  row[at.column] = value;
  next[at.row] = row;
  return next;
}

/** A cell that was not saved, what was typed there, and why. */
export type Unsaved = { at: Position; value: string; error: unknown; undo: boolean };

/** When a cell was opened, among the changes made elsewhere. */
export type CellMark = { steps: { before: CellPlace; after: CellPlace }[]; from: number };

/** What a table in a note shows and saves: one write after another, each checked against the file. */
export class CellWriter {
  private host: CellHost;
  private place: CellPlace;
  private view: { show: (change: (rows: Rows) => Rows) => void; saved: (place: CellPlace) => void; unsaved: (all: Unsaved[]) => void };
  private queue: Promise<void> = Promise.resolve();
  private waiting: { at: Position; value: string }[] = [];
  /** After a failed write, what the file holds where a later write in the queue expects the failed value. */
  private held = new Map<string, string>();
  private problems = new Map<string, Unsaved>();
  /** What others changed since the last version taken over, in order: a cell opened before a step is looked for across it. */
  private steps: { before: CellPlace; after: CellPlace }[] = [];
  private done: { at: Position; before: string; after: string; rows: Rows }[] = [];
  /** Every version seen so far: one of them that comes late is not news. */
  private known = new Set<string>();

  constructor(host: CellHost, place: CellPlace, view: CellWriter["view"]) {
    this.host = host;
    this.place = place;
    this.known.add(place.note.revision);
    this.view = view;
  }

  /**
   * The version the note now shows. One seen before is left out: it may come late. If the file did go back
   * to it, the next write finds that out by its revision.
   */
  adopt(place: CellPlace) {
    if (place.note.path !== this.place.note.path) { this.done = []; this.known.clear(); }
    else if (this.known.has(place.note.revision)) return;
    this.known.add(place.note.revision);
    if (!this.waiting.length) { this.place = place; this.steps = []; return; }
    // A cell still being saved is checked against the version it was typed over.
    const from = this.place;
    void this.enqueue(async () => { if (this.place === from) this.follow(place); });
  }

  /** `rows` from the file, with what is still being saved on top. */
  over = (rows: Rows): Rows => this.waiting.reduce((now, { at, value }) => put(now, at, value), rows);

  /** Everything written here so far is in the file, or known to have failed. */
  settled = (): Promise<void> => this.queue;

  canUndo = () => this.done.length > 0;

  /** Taken when a cell is opened, and given back when it is written. */
  mark = (): CellMark => ({ steps: this.steps, from: this.steps.length });

  write(at: Position, before: string, value: string, mark = this.mark()): Promise<void> {
    const wait = { at, value };
    this.waiting.push(wait);
    this.view.show((rows) => put(rows, at, value));
    return this.enqueue(async () => {
      const expected = this.held.get(key(at)) ?? before;
      this.held.delete(key(at));
      try {
        for (const { before, after } of mark.steps.slice(mark.from)) {
          if (!sameCell(await readRows(this.host, before), await readRows(this.host, after), at)) throw new CellConflict(this.place);
        }
        await this.save(at, expected, value);
        this.waiting.splice(this.waiting.indexOf(wait), 1);
        const rows = await readRows(this.host, this.place).catch(() => null);
        if (rows) this.done.push({ at, before: expected, after: value, rows });
      } catch (error) {
        this.waiting.splice(this.waiting.indexOf(wait), 1);
        if (this.waiting.some((other) => key(other.at) === key(at))) this.held.set(key(at), expected);
        await this.failed({ at, value, error, undo: false });
      }
    });
  }

  /** Takes back the last cell written here, only while the file still holds it. */
  undo(): Promise<void> {
    return this.enqueue(async () => {
      const last = this.done.pop();
      if (!last) return;
      try {
        if (!sameCell(last.rows, await readRows(this.host, this.place), last.at)) throw new CellConflict(this.place);
        await this.save(last.at, last.after, last.before);
        this.view.show((rows) => this.over(put(rows, last.at, last.before)));
      } catch (error) {
        if (!(error instanceof CellConflict)) this.done.push(last);
        await this.failed({ at: last.at, value: last.before, error, undo: true });
      }
    });
  }

  dismiss() {
    this.problems.clear();
    this.view.unsaved([]);
  }

  private async save(at: Position, before: string, value: string) {
    const from = this.place;
    const { previous, ...place } = await writeCell(this.host, from, at, before, value);
    if (previous !== from.note.source) this.steps.push({ before: from, after: { ...place, note: { ...place.note, source: previous } } });
    this.place = place;
    this.known.add(this.place.note.revision);
    if (this.problems.delete(key(at))) this.view.unsaved([...this.problems.values()]);
    this.view.saved(this.place);
  }

  /** Shows what the file holds again, and keeps saying what was not saved until that cell is. */
  private async failed(what: Unsaved) {
    this.problems.set(key(what.at), what);
    this.view.unsaved([...this.problems.values()]);
    const latest = what.error instanceof CellConflict ? what.error.place : await follow(this.host, this.place).catch(() => null);
    const place = latest ?? this.place;
    const rows = await readRows(this.host, place).catch(() => null);
    if (!rows) return;
    if (place.note.revision !== this.place.note.revision) {
      this.follow(place);
      this.known.add(place.note.revision);
      this.view.saved(place);
    }
    this.view.show(() => this.over(rows));
  }

  private follow(place: CellPlace) {
    this.steps.push({ before: this.place, after: place });
    this.place = place;
  }

  private enqueue(job: () => Promise<void>): Promise<void> {
    this.queue = this.queue.then(job).catch(() => undefined);
    return this.queue;
  }
}

const key = (at: Position) => `${at.row}:${at.column}`;
